#!/usr/bin/env node
// The test inventory (codebase health round, CH-05): which tests a run collected or ran, as a multiset of ids, and the
// diff between two runs. It's the proof for every CI layout change (a split job, a moved project, a draft-PR rule): the
// tests after must be exactly the tests before, none in two places, no new skip, and the projects that must run
// non-empty.
//
// An id is `[project] file › title`, counted (a repeat or a parameterised test with the same title adds one more). The
// inputs it reads, by shape:
//   - a Playwright JSON report: `npx playwright test --reporter=json` (executed) or `--list --reporter=json` (collected);
//     ci.yml's jobs write one beside every run (playwright.config.ts adds the json reporter on CI);
//   - `vitest list --json=<file>` output (collected), whose paths are absolute: run `normalize` where it was made;
//   - scripts/vitest-collect.mjs's output (collected, every test loaded as a run loads it; already an inventory);
//   - an inventory this script or scripts/test-inventory-vitest-reporter.mjs wrote (format test-inventory/1).
// A fast-check property's title carries its random seed (`(with seed=123)`); the seed is dropped from the id. A UUID in a
// title (a test that names a random path) reads as `<uuid>`, so two collects of the same code give the same ids.
//
// Commands (exit 0 pass, 1 a finding, 2 usage or an unreadable input):
//   normalize <input>... --out <file> [--suite <label>]   the inputs as one inventory (a suite's shards, put back
//       together); --suite prefixes every project
//   check <input>... [--collected <input>]... [--require <sel>]...
//       every --require selector ran (passed or failed, not skipped); with --collected, the inputs ran exactly the
//       collected ids, each once (a skipped test the collected list leaves out is allowed: `vitest list` omits them).
//       Collect Vitest with scripts/vitest-collect.mjs: `vitest list`'s default static parse leaves `.each` rows and
//       loops unexpanded, so its ids aren't the ids a run reports.
//   compare --before <input>... --after <input>... [--require <sel>]... [--alias <from>=<to>]... [--markdown <file>]
//       the after multiset equals the before one (no id removed, none added, none duplicated), no id skipped after that
//       wasn't skipped before, no input carries a run error, and every --require selector is non-empty after. --alias
//       renames a project on both sides first (an A/B that moves files to another project: server-pure=server)
//   removed --base <input>... --head <input>... [--declared <file>] [--markdown <file>]
//       ci.yml's inventory job (CH-05's compare, automated in the codebase health round's PR-7): every test id the base
//       collected is still collected at the head, as often, unless a declaration names it. New ids are fine. A
//       declaration is a line `<selector> -- <why it goes and what covers it now>` (blank lines and # comments skipped);
//       ci.yml passes the lines a change adds to app/test-removals.txt, so a removal is declared in the change that
//       makes it. A declaration that matches no removed id fails too (it names nothing, so it's a typo or stale).
//       A declaration names a file or one test, never a whole project:
//         - `project|file`: the whole file, only when the head has no test left in it (else name each test);
//         - `project|file|title`: that exact title (every copy of it: a repeat or a same-titled row);
//         - `project|file|title stem*`: one test whose title varies from run to run; it may excuse only one id.
//       Each declaration's line in the output says how many ids it excused.
// A selector (--require) is `project`, `project|file` or `project|file|title prefix`.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const FORMAT = 'test-inventory/1'
const STATUSES = new Set(['listed', 'passed', 'failed', 'skipped'])

class UsageError extends Error {}

/** A fast-check property's random seed, dropped so two runs of the same property share an id. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
export const normalTitle = title => title.replace(/ \(with seed=-?\d+\)/g, '').replace(UUID, '<uuid>')
export const idOf = t => `[${t.project}] ${t.file} › ${t.title}`

function entry(project, file, title, status, skip) {
  if (typeof project !== 'string' || !project) throw new UsageError(`a test without a project: ${JSON.stringify({ file, title })}`)
  if (typeof file !== 'string' || !file) throw new UsageError(`a test without a file: ${JSON.stringify({ project, title })}`)
  if (typeof title !== 'string') throw new UsageError(`a test without a title: ${JSON.stringify({ project, file })}`)
  if (!STATUSES.has(status)) throw new UsageError(`a test with status ${JSON.stringify(status)}: ${project} ${file} ${title}`)
  return { project, file, title: normalTitle(title), status, ...(skip ? { skip } : {}) }
}

// Playwright: each top-level suite is a file (its title the path under testDir), nested suites are describes (an
// anonymous describe has an empty title, which a test's title path leaves out). A listed test has no results; one that
// is skipped in its declaration (test.skip(title, ...)) expects `skipped` even when listed.
const PW_STATUS = { passed: 'passed', failed: 'failed', timedOut: 'failed', interrupted: 'failed', skipped: 'skipped' }
function fromPlaywright(report) {
  const tests = []
  const walk = (suite, file, titles) => {
    for (const spec of suite.specs ?? []) {
      const title = [...titles, spec.title].join(' › ')
      for (const t of spec.tests ?? []) {
        const last = t.results?.at(-1)
        const status = last ? PW_STATUS[last.status] : t.expectedStatus === 'skipped' ? 'skipped' : 'listed'
        if (!status) throw new UsageError(`Playwright result status ${JSON.stringify(last.status)} for ${title}`)
        const annotations = [...(t.annotations ?? []), ...(last?.annotations ?? [])]
        const skip = status === 'skipped' ? annotations.find(a => a.type === 'skip' || a.type === 'fixme')?.description ?? '(no reason)' : undefined
        tests.push(entry(t.projectName, spec.file ?? file, title, status, skip))
      }
    }
    for (const child of suite.suites ?? []) walk(child, child.file ?? file, child.title ? [...titles, child.title] : titles)
  }
  for (const fileSuite of report.suites) walk(fileSuite, fileSuite.file, [])
  const errors = (report.errors ?? []).map(e => String(e.message ?? e.value ?? JSON.stringify(e)).split('\n')[0])
  return { format: FORMAT, errors, tests }
}

// `vitest list --json`: [{ name: 'describe > test', file: '/abs/path', projectName }]. Collected only.
function fromVitestList(list, root) {
  const tests = list.map(t => {
    const rel = path.isAbsolute(t.file) ? path.relative(root, t.file) : t.file
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new UsageError(`${t.file} is outside ${root}: normalize a vitest list where it was made`)
    return entry(t.projectName || '(default)', rel.split(path.sep).join('/'), t.name, 'listed')
  })
  return { format: FORMAT, errors: [], tests }
}

/** Any input as an inventory. `root` relativizes a vitest list's absolute paths. */
export function toInventory(data, { root = process.cwd(), suite } = {}) {
  let inv
  if (data?.format === FORMAT) {
    if (!Array.isArray(data.tests) || !Array.isArray(data.errors)) throw new UsageError('an inventory without tests or errors')
    inv = { format: FORMAT, errors: data.errors.map(String), tests: data.tests.map(t => entry(t.project, t.file, t.title, t.status, t.skip)) }
  } else if (Array.isArray(data?.suites) && data.config) inv = fromPlaywright(data)
  else if (Array.isArray(data) && data.every(t => t && typeof t.name === 'string' && typeof t.file === 'string')) inv = fromVitestList(data, root)
  else throw new UsageError('not a Playwright JSON report, a vitest list --json output or a test inventory')
  if (suite) inv.tests = inv.tests.map(t => ({ ...t, project: `${suite}/${t.project}` }))
  return inv
}

function readInput(file, opts) {
  let data
  try { data = JSON.parse(readFileSync(file, 'utf8')) } catch (e) { throw new UsageError(`${file}: ${e.message}`) }
  try { return toInventory(data, opts) } catch (e) { throw e instanceof UsageError ? new UsageError(`${file}: ${e.message}`) : e }
}

const merge = invs => ({ format: FORMAT, errors: invs.flatMap(i => i.errors), tests: invs.flatMap(i => i.tests) })

function counts(tests, pick = () => true) {
  const m = new Map()
  for (const t of tests) if (pick(t)) m.set(idOf(t), (m.get(idOf(t)) ?? 0) + 1)
  return m
}

export function parseSelector(s) {
  const [project, file, title] = s.split('|')
  if (!project || s.split('|').length > 3) throw new UsageError(`a selector is project, project|file or project|file|title prefix; got ${JSON.stringify(s)}`)
  return { text: s, matches: t => t.project === project && (!file || t.file === file) && (!title || t.title.startsWith(title)) }
}

/** Selectors that matched nothing (`ran`: nothing passed or failed). */
function emptySelectors(tests, selectors, ran) {
  return selectors.filter(sel => !tests.some(t => sel.matches(t) && (!ran || t.status === 'passed' || t.status === 'failed'))).map(s => s.text)
}

/** The diff of two inventories. Every list empty means the layout change kept every test exactly once. */
export function compare(before, after, { require = [] } = {}) {
  const b = counts(before.tests), a = counts(after.tests)
  const removed = [], added = [], duplicated = []
  for (const [id, n] of b) {
    const m = a.get(id) ?? 0
    if (m < n) removed.push(n === 1 && m === 0 ? id : `${id} (${n} before, ${m} after)`)
    else if (m > n) duplicated.push(`${id} (${n} before, ${m} after)`)
  }
  for (const [id, m] of a) if (!b.has(id)) added.push(m === 1 ? id : `${id} (${m} times)`)
  // A new skip needs results on both sides: a collected list says nothing about a skip decided while running.
  const ran = inv => inv.tests.some(t => t.status !== 'listed')
  const skipsCompared = ran(before) && ran(after)
  const newSkips = []
  if (skipsCompared) {
    const bs = counts(before.tests, t => t.status === 'skipped'), as = counts(after.tests, t => t.status === 'skipped')
    for (const [id, n] of as) if (n > (bs.get(id) ?? 0)) {
      const reason = after.tests.find(t => idOf(t) === id && t.status === 'skipped').skip
      newSkips.push(`${id} (skip: ${reason})`)
    }
  }
  const errors = [...before.errors.map(e => `before: ${e}`), ...after.errors.map(e => `after: ${e}`)]
  const empty = emptySelectors(after.tests, require.map(parseSelector), false)
  const ok = !removed.length && !added.length && !duplicated.length && !newSkips.length && !errors.length && !empty.length
  return { ok, before: before.tests.length, after: after.tests.length, skipsCompared, removed, added, duplicated, newSkips, errors, empty }
}

/** A declared removal: `project|file[|title[*]] -- <reason>` (the header says what each form may excuse). */
export function parseDeclaration(line) {
  const at = line.indexOf(' -- ')
  const reason = at < 0 ? '' : line.slice(at + 4).trim()
  if (at < 0 || !reason) throw new UsageError(`a declared removal is \`<selector> -- <why it goes and what covers it now>\`; got ${JSON.stringify(line)}`)
  const text = line.slice(0, at).trim()
  const parts = text.split('|')
  const [project, file, title] = parts
  if (!project || !file || parts.length > 3 || title === '' || title === '*') throw new UsageError(`a declared removal names project|file or project|file|title (a whole project can't be declared); got ${JSON.stringify(text)}`)
  const stem = title?.endsWith('*') ? title.slice(0, -1) : undefined
  const matches = t => t.project === project && t.file === file && (title === undefined || (stem !== undefined ? t.title.startsWith(stem) : t.title === title))
  return { text, project, file, kind: title === undefined ? 'file' : stem !== undefined ? 'stem' : 'title', matches, reason }
}

export const parseDeclarations = text => text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(parseDeclaration)

/** The ids the head lost against the base, each matched to a declaration or not. Additions are listed, never a finding. */
export function removals(base, head, { declared = [] } = {}) {
  const b = counts(base.tests), h = counts(head.tests)
  const byId = new Map(base.tests.map(t => [idOf(t), t]))
  const lost = []
  for (const [id, n] of b) {
    const m = h.get(id) ?? 0
    if (m < n) lost.push({ id, test: byId.get(id), text: n === 1 && m === 0 ? id : `${id} (${n} before, ${m} after)` })
  }
  const added = []
  for (const [id, m] of h) if (m > (b.get(id) ?? 0)) added.push(b.has(id) ? `${id} (${b.get(id)} before, ${m} after)` : id)
  const declaredRemoved = [], undeclared = []
  const excused = new Map(declared.map(d => [d, 0]))
  for (const r of lost) {
    const d = declared.find(sel => sel.matches(r.test))
    if (!d) { undeclared.push(r.text); continue }
    declaredRemoved.push(`${r.text} (declared: ${d.reason})`)
    excused.set(d, excused.get(d) + (b.get(r.id) - (h.get(r.id) ?? 0)))
  }
  const unused = declared.filter(d => !excused.get(d)).map(d => d.text)
  // Too broad: a file line while the head still has tests in that file, or a stem that excused more than one id.
  const tooBroad = []
  for (const d of declared) {
    if (!excused.get(d)) continue
    if (d.kind === 'file') {
      const left = head.tests.filter(t => t.project === d.project && t.file === d.file).length
      if (left) tooBroad.push(`${d.text}: the head still has ${left} test(s) in this file; name each removed test`)
    }
    if (d.kind === 'stem' && excused.get(d) > 1) tooBroad.push(`${d.text}: a title stem may excuse one id, it matched ${excused.get(d)}; name each test`)
  }
  const perDeclaration = declared.filter(d => excused.get(d)).map(d => `${d.text}: ${excused.get(d)} id(s)`)
  const errors = [...base.errors.map(e => `base: ${e}`), ...head.errors.map(e => `head: ${e}`)]
  return { ok: !undeclared.length && !unused.length && !tooBroad.length && !errors.length, base: base.tests.length, head: head.tests.length, undeclared, declared: declaredRemoved, perDeclaration, tooBroad, unused, added, errors }
}

export function removalsMarkdown(r) {
  const lines = [`Test inventory, base against head: ${r.base} before, ${r.head} after. ${r.ok ? 'No undeclared removal.' : 'FAIL.'}`, '']
  const section = (title, items) => {
    lines.push(`- ${title}: ${items.length}`)
    for (const i of items) lines.push(`  - \`${i}\``)
  }
  section('Removed and not declared (declare each in app/test-removals.txt, or bring it back)', r.undeclared)
  section('Removed as declared', r.declared)
  section('Ids each declaration excused', r.perDeclaration)
  section('Declarations too broad', r.tooBroad)
  section('Declared but not removed (a typo or a stale line)', r.unused)
  section('Run errors', r.errors)
  section('Added', r.added)
  return lines.join('\n') + '\n'
}

/** One run's own inventory: every selector ran, and (given the collected list) every collected id ran exactly once. */
export function check(run, { collected, require = [] } = {}) {
  const missing = [], extra = []
  if (collected) {
    const c = counts(collected.tests), r = counts(run.tests)
    for (const [id, n] of c) if ((r.get(id) ?? 0) < n) missing.push(id)
    // `vitest list` leaves out a test that is skipped in its declaration (describe.skip, runIf(false)): a skipped
    // test the list didn't name isn't extra.
    const skipped = counts(run.tests, t => t.status === 'skipped')
    for (const [id, m] of r) if (m - (skipped.get(id) ?? 0) > (c.get(id) ?? 0)) extra.push(id)
  }
  const empty = emptySelectors(run.tests, require.map(parseSelector), true)
  const notRun = run.tests.filter(t => t.status === 'listed').map(idOf)
  return { ok: !missing.length && !extra.length && !empty.length && !notRun.length && !run.errors.length, tests: run.tests.length, missing, extra, empty, notRun, errors: run.errors }
}

export function markdown(r) {
  const lines = [`Test inventory: ${r.before} before, ${r.after} after. ${r.ok ? 'Identical.' : 'Different.'}`, '']
  const section = (title, items) => {
    lines.push(`- ${title}: ${items.length}`)
    for (const i of items) lines.push(`  - \`${i}\``)
  }
  section('Removed', r.removed)
  section('Added', r.added)
  section('Duplicated (ran more often after)', r.duplicated)
  if (r.skipsCompared) section('New skips', r.newSkips)
  else lines.push('- New skips: not compared (one side is a collected list, not a run)')
  section('Run errors', r.errors)
  section('Required but empty after', r.empty)
  return lines.join('\n') + '\n'
}

function args(argv, multi) {
  const out = { _: [] }
  for (const k of multi) out[k] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out._.push(a); continue }
    const k = a.slice(2), v = argv[++i]
    if (v === undefined) throw new UsageError(`${a} needs a value`)
    if (multi.includes(k)) out[k].push(v)
    else if (k in out) throw new UsageError(`${a} given twice`)
    else out[k] = v
  }
  return out
}

export function main(argv, log = console.log) {
  const [cmd, ...rest] = argv
  if (cmd === 'normalize') {
    const o = args(rest, [])
    if (!o._.length || !o.out) throw new UsageError('normalize <input>... --out <file> [--suite <label>]')
    const inv = merge(o._.map(f => readInput(f, { suite: o.suite })))
    writeFileSync(o.out, JSON.stringify(inv) + '\n')
    log(`${o._.join(', ')}: ${inv.tests.length} tests, ${inv.errors.length} run errors, written to ${o.out}`)
    return 0
  }
  if (cmd === 'check') {
    const o = args(rest, ['collected', 'require'])
    if (!o._.length) throw new UsageError('check <input>... [--collected <input>]... [--require <selector>]...')
    const r = check(merge(o._.map(f => readInput(f))), { collected: o.collected.length ? merge(o.collected.map(f => readInput(f))) : undefined, require: o.require })
    log(`${r.tests} tests in ${o._.join(', ')}`)
    const say = (what, items) => { if (items.length) log(`${what} (${items.length}):\n${items.map(i => `  ${i}`).join('\n')}`) }
    say('Collected but not run', r.missing)
    say('Run but not collected, or run more often', r.extra)
    say('Required selectors that ran nothing', r.empty)
    say('Listed, never run', r.notRun)
    say('Run errors', r.errors)
    log(r.ok ? 'check: pass' : 'check: FAIL')
    return r.ok ? 0 : 1
  }
  if (cmd === 'compare') {
    const o = args(rest, ['before', 'after', 'require', 'alias'])
    if (!o.before.length || !o.after.length || o._.length) throw new UsageError('compare --before <input>... --after <input>... [--require <selector>]... [--alias <from>=<to>]... [--markdown <file>]')
    const alias = new Map(o.alias.map(a => {
      const m = /^([^=]+)=([^=]+)$/.exec(a)
      if (!m) throw new UsageError(`--alias is <from>=<to>; got ${JSON.stringify(a)}`)
      return [m[1], m[2]]
    }))
    const rename = inv => ({ ...inv, tests: inv.tests.map(t => (alias.has(t.project) ? { ...t, project: alias.get(t.project) } : t)) })
    const r = compare(rename(merge(o.before.map(f => readInput(f)))), rename(merge(o.after.map(f => readInput(f)))), { require: o.require })
    const md = markdown(r)
    if (o.markdown) writeFileSync(o.markdown, md)
    log(md.trimEnd())
    log(r.ok ? 'compare: identical' : 'compare: FAIL')
    return r.ok ? 0 : 1
  }
  if (cmd === 'removed') {
    const o = args(rest, ['base', 'head'])
    if (!o.base.length || !o.head.length || o._.length) throw new UsageError('removed --base <input>... --head <input>... [--declared <file>] [--markdown <file>]')
    let declared = []
    if (o.declared) {
      let text
      try { text = readFileSync(o.declared, 'utf8') } catch (e) { throw new UsageError(`${o.declared}: ${e.message}`) }
      declared = parseDeclarations(text)
    }
    const r = removals(merge(o.base.map(f => readInput(f))), merge(o.head.map(f => readInput(f))), { declared })
    const md = removalsMarkdown(r)
    if (o.markdown) writeFileSync(o.markdown, md)
    log(md.trimEnd())
    log(r.ok ? 'removed: pass' : 'removed: FAIL')
    return r.ok ? 0 : 1
  }
  throw new UsageError('usage: test-inventory.mjs normalize|check|compare|removed (see the header)')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (e) {
    if (!(e instanceof UsageError)) throw e
    console.error(`test-inventory: ${e.message}`)
    process.exitCode = 2
  }
}
