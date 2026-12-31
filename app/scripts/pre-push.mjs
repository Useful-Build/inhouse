#!/usr/bin/env node
// The local pre-push gate and the early CI test-removal check.
//
// Hook mode (.githooks/pre-push feeds it git's pre-push ref updates on stdin):
//   reads each pushed branch update, finds its base (the remote's old sha, or the merge base with the
//   upstream/origin/main for a new branch), and runs the pr-gates checks from .github/workflows/ci.yml against
//   that range: PR size (reusing scripts/size/pr-size.mjs; a warning here, since only CI sees the large-pr label), the Verified: trailer (every pushed commit that isn't on
//   origin/main), check-comment-ids.mjs and check-scratch-files.mjs. It then runs the changed-test-file removal
//   check below. Exits 1 on any failure. Agents never skip it (the rules forbid `git push --no-verify`): fix what it names.
//
// Removed mode (used by ci.yml's changes job and by the local hook):
//   node app/scripts/pre-push.mjs --removed <base> <head>
//   Lists test titles added and removed in test files changed between <base> and <head>. Vitest files are read
//   statically from git (`test(`/`it(`/`describe(` string titles, nested describes joined with ` > `); Playwright
//   specs are listed at each commit with `playwright test --list` in a temporary worktree, so loops and dynamic titles
//   expand as the run sees them. Any removed test not named by a line ADDED under app/test-removals/ in the range
//   fails the check and prints the exact declaration line to add. This is a fast early check, not the proof:
//   ci.yml's inventory job remains the full base/head inventory comparison.
//
// The static Vitest parser ignores titles that are dynamic (a template with ${...} or a `.each`/`.for` table): their
// real ids are only known to the inventory collector, so leaving them out avoids printing a line that would not match.
// Any fallback prints a ::warning:: naming why.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BUILD_PLACEHOLDERS, PLAYWRIGHT_ENV } from './test-ids.mjs'
import { normalTitle, parseDeclarations, toInventory } from './test-inventory.mjs'
import { REMOVALS_PATHS } from './gate/lanes.mjs'

const FULL_SHA = /^[0-9a-f]{40}$/
const ZERO_SHA = '0'.repeat(40)
const DECLARATION_REASON = '<why it goes, and what covers its behaviour now>'
const VITEST_SCRIPTS_EXCLUDED = new Set(['scripts/check-hub-build.test.mjs', 'scripts/check-hub-config.test.mjs'])
const OPS_SERVER_TESTS = /^ops\/(?:backup|retention|export|delete|coverage)\/.*\.test\.ts$/

/** The test file's project and app-relative path, or null when the path is not a tracked suite test file. */
export function testFileInfo(repoPath) {
  const p = repoPath.replace(/\\/g, '/')
  if (p.startsWith('app/e2e/') && p.endsWith('.spec.ts')) return { kind: 'playwright', appPath: p.slice(4) }
  if (!p.startsWith('app/')) return null
  const rel = p.slice(4)
  const vitest = (project, file = rel) => ({ kind: 'vitest', project, file })
  if (/^(?:src|build-support|shared|evals)\/.*\.test\.ts$/.test(rel)) return vitest('node')
  if (/^e2e\/support\/.*\.test\.ts$/.test(rel)) return vitest('node')
  if (/^ops\/.*\.test\.ts$/.test(rel)) return vitest(OPS_SERVER_TESTS.test(rel) ? 'server' : 'node')
  if (/^server\/.*\.test\.ts$/.test(rel)) return vitest('server')
  if (/^scripts\/.*\.test\.mjs$/.test(rel)) return VITEST_SCRIPTS_EXCLUDED.has(rel) ? null : vitest('node')
  if (/^hub\/.*\.test\.ts$/.test(rel)) {
    if (/\.eval\.workers\.test\.ts$/.test(rel)) return vitest('hub/workers-eval')
    if (/\.workers\.test\.ts$/.test(rel)) return vitest('hub/workers')
    return vitest('hub/node')
  }
  if (/^connector-kit\/.*\.test\.ts$/.test(rel)) return vitest(/\.workers\.test\.ts$/.test(rel) ? 'hub/workers' : 'hub/node')
  if (/^test\/connectors\/mcp\/.*\.test\.ts$/.test(rel)) return vitest('hub/node')
  if (/^runner\/test\/.*\.test\.ts$/.test(rel)) return vitest('runner/(default)')
  return null
}

// --- Vitest static title parser -------------------------------------------------------------------------------------
// A small JavaScript lexer is enough to find test/it/describe calls without running the file. It drops comments and
// handles strings, template literals, regex literals and identifier chains so a property named `test` or a commented
// example never becomes a title.

const REGEX_PREFIX_KEYWORDS = new Set(['return', 'case', 'throw', 'else', 'do', 'typeof', 'void', 'delete', 'in', 'of', 'yield', 'await', 'new'])
const REGEX_PREFIX_PUNCT = new Set([
  '(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '^', '~', '+', '-', '*', '%', '<', '>',
])

const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' }

/** The escape whose backslash is at `i`, in a string or a template: what it stands for, and where it ends. */
function readEscape(source, i) {
  const code = /^(?:u\{([0-9a-f]+)\}|u([0-9a-f]{4})|x([0-9a-f]{2}))/i.exec(source.slice(i + 1, i + 12))
  if (code) return { value: String.fromCodePoint(parseInt(code[1] ?? code[2] ?? code[3], 16)), end: i + 1 + code[0].length }
  const next = source[i + 1]
  if (next === '\n') return { value: '', end: i + 2 }
  if (next === '\r') return { value: '', end: source[i + 2] === '\n' ? i + 3 : i + 2 }
  return { value: ESCAPES[next] ?? next ?? '', end: i + 2 }
}

function skipQuoted(source, i, quote) {
  let value = ''
  while (i < source.length) {
    const c = source[i]
    if (c === quote) return { value, end: i + 1 }
    if (c === '\\') {
      const e = readEscape(source, i)
      value += e.value
      i = e.end
      continue
    }
    value += c
    i += 1
  }
  return { value, end: source.length }
}

function skipTemplateExpression(source, i) {
  let depth = 1
  while (i < source.length && depth > 0) {
    const c = source[i]
    if (c === "'" || c === '"') { i = skipQuoted(source, i + 1, c).end; continue }
    if (c === '`') { i = readTemplate(source, i + 1).end; continue }
    if (c === '/' && source[i + 1] === '/') { i += 2; while (i < source.length && source[i] !== '\n') i += 1; continue }
    if (c === '/' && source[i + 1] === '*') { i += 2; while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1; i += 2; continue }
    if (c === '{') depth += 1
    else if (c === '}') depth -= 1
    i += 1
  }
  return i
}

function readTemplate(source, i) {
  let value = ''
  let dynamic = false
  while (i < source.length) {
    const c = source[i]
    if (c === '`') return { value, dynamic, end: i + 1 }
    if (c === '\\') {
      const e = readEscape(source, i)
      value += e.value
      i = e.end
      continue
    }
    if (c === '$' && source[i + 1] === '{') {
      dynamic = true
      i = skipTemplateExpression(source, i + 2)
      continue
    }
    value += c
    i += 1
  }
  return { value, dynamic, end: source.length }
}

function tokenize(source) {
  const tokens = []
  const identStart = /[A-Za-z_$]/
  const identPart = /[A-Za-z0-9_$]/
  const digit = /[0-9]/
  const regexAllowed = () => {
    const prev = tokens[tokens.length - 1]
    if (!prev) return true
    if (prev.type === 'ident') return REGEX_PREFIX_KEYWORDS.has(prev.value)
    if (prev.type === 'punct') return REGEX_PREFIX_PUNCT.has(prev.value)
    return false
  }
  let i = 0
  while (i < source.length) {
    const c = source[i]
    if (/\s/.test(c)) { i += 1; continue }
    if (c === '/' && source[i + 1] === '/') { i += 2; while (i < source.length && source[i] !== '\n') i += 1; continue }
    if (c === '/' && source[i + 1] === '*') { i += 2; while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1; i += 2; continue }
    if (c === "'" || c === '"') {
      const q = skipQuoted(source, i + 1, c)
      tokens.push({ type: 'string', value: q.value, dynamic: false })
      i = q.end
      continue
    }
    if (c === '`') {
      const t = readTemplate(source, i + 1)
      tokens.push({ type: 'string', value: t.value, dynamic: t.dynamic })
      i = t.end
      continue
    }
    if (c === '/' && regexAllowed()) {
      i += 1
      let inClass = false
      while (i < source.length) {
        const r = source[i]
        if (r === '\\') { i += 2; continue }
        if (r === '[') inClass = true
        else if (r === ']') inClass = false
        else if (r === '/' && !inClass) { i += 1; break }
        else if (r === '\n') break
        i += 1
      }
      while (i < source.length && /[a-z]/i.test(source[i])) i += 1
      tokens.push({ type: 'regex' })
      continue
    }
    if (identStart.test(c)) {
      let j = i + 1
      while (j < source.length && identPart.test(source[j])) j += 1
      tokens.push({ type: 'ident', value: source.slice(i, j) })
      i = j
      continue
    }
    if (digit.test(c)) {
      let j = i + 1
      while (j < source.length && /[0-9a-fA-FxXoObBn._]/.test(source[j])) j += 1
      tokens.push({ type: 'number', value: source.slice(i, j) })
      i = j
      continue
    }
    tokens.push({ type: 'punct', value: c })
    i += 1
  }
  return tokens
}

const isPunct = (t, value) => t?.type === 'punct' && t.value === value
const PAIRS = { '(': ')', '[': ']', '{': '}' }

/** The index of the bracket that closes the one at `open`, or -1. */
function matching(tokens, open, end) {
  const from = tokens[open].value
  let depth = 0
  for (let i = open; i < end; i += 1) {
    if (isPunct(tokens[i], from)) depth += 1
    else if (isPunct(tokens[i], PAIRS[from]) && --depth === 0) return i
  }
  return -1
}

/** Where a call's callback starts, just past its own `=>` or `function`; -1 when it has none. Options before it are skipped whole. */
function callbackStart(tokens, open, close) {
  for (let i = open + 1; i < close; i += 1) {
    const t = tokens[i]
    if (t.type === 'ident' && t.value === 'function') return i + 1
    if (isPunct(t, '=') && isPunct(tokens[i + 1], '>')) return i + 2
    if (t.type === 'punct' && PAIRS[t.value]) {
      const skipTo = matching(tokens, i, close)
      if (skipTo === -1) return -1
      i = skipTo
    }
  }
  return -1
}

const MODIFIERS_WITH_ARGS = new Set(['each', 'for', 'extend', 'skipIf', 'runIf', 'scoped'])

function parseCallChain(tokens, start, end) {
  let j = start + 1
  let table = false
  while (j < end && tokens[j].type === 'punct' && tokens[j].value === '.') {
    const nameTok = tokens[j + 1]
    if (!nameTok || nameTok.type !== 'ident') return null
    const name = nameTok.value
    if (name === 'each' || name === 'for') table = true
    j += 2
    if (MODIFIERS_WITH_ARGS.has(name) && tokens[j]?.type === 'punct' && tokens[j].value === '(') {
      const close = matching(tokens, j, end)
      if (close === -1) return null
      j = close + 1
    }
  }
  if (!(tokens[j]?.type === 'punct' && tokens[j].value === '(')) return null
  const open = j
  const close = matching(tokens, open, end)
  if (close === -1) return null
  const first = tokens[open + 1]
  if (!first || first.type !== 'string' || first.dynamic || table) {
    return { title: null, dynamic: true, open, close, after: close + 1 }
  }
  return { title: first.value, dynamic: false, open, close, after: close + 1 }
}

function parseScope(tokens, start, end, describes, out) {
  let i = start
  while (i < end) {
    const tok = tokens[i]
    if (tok.type === 'ident' && (tok.value === 'test' || tok.value === 'it' || tok.value === 'describe')) {
      const prev = tokens[i - 1]
      if (prev && prev.type === 'punct' && (prev.value === '.' || prev.value === '?')) { i += 1; continue }
      const call = parseCallChain(tokens, i, end)
      if (!call) { i += 1; continue }
      if (tok.value === 'describe') {
        const body = callbackStart(tokens, call.open, call.close)
        if (call.title !== null && body !== -1) parseScope(tokens, body, call.close, [...describes, call.title], out)
        i = call.after
        continue
      }
      if (call.title !== null && !call.dynamic) out.push(normalTitle([...describes, call.title].join(' > ')))
      i = call.after
      continue
    }
    i += 1
  }
}

/** The full test titles (`describe > test`) statically readable in a Vitest source file. */
export function parseVitestTitles(source) {
  const tokens = tokenize(source)
  const out = []
  parseScope(tokens, 0, tokens.length, [], out)
  return out
}

// --- git and Playwright helpers -------------------------------------------------------------------------------------

function git(root, args, input) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: root, encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024 })
  if (r.error) throw r.error
  if (r.status !== 0) {
    const why = (r.stderr || r.stdout || '').trim().split('\n').slice(0, 4).join('\n')
    throw new Error(`git ${args.join(' ')} failed (exit ${r.status ?? r.signal})${why ? `:\n${why}` : ''}`)
  }
  return r.stdout
}

function commitExists(root, sha) {
  const r = spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: root, encoding: 'utf8' })
  return r.status === 0
}

// Read from the tree, which every checkout has. CI's checkout has no old file contents, so asking for the file itself
// would download it, and a failed download would read as "no such file" and hide the tests removed from it.
function fileExistsAt(root, sha, repoPath) {
  return git(root, ['ls-tree', '--name-only', sha, '--', repoPath]) !== ''
}

function vitestEntries(root, sha, testInfo, repoPath) {
  const source = git(root, ['show', `${sha}:${repoPath}`])
  return parseVitestTitles(source).map(title => ({ project: testInfo.project, file: testInfo.file, title, status: 'listed' }))
}

function makePlaceholders(appDir) {
  for (const rel of BUILD_PLACEHOLDERS) {
    const file = path.join(appDir, rel)
    if (existsSync(file)) continue
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '{}\n')
  }
}

/** List Playwright tests for `specs` (app-relative paths) at commit `sha` in a throwaway worktree. */
function listPlaywright(root, sha, specs) {
  if (!specs.length) return []
  const sourceModules = path.join(root, 'app', 'node_modules')
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'inhouse-pre-push-'))
  let added = false
  try {
    git(root, ['worktree', 'add', '--detach', '-q', tmp, sha])
    added = true
    const appDir = path.join(tmp, 'app')
    const modules = path.join(appDir, 'node_modules')
    if (!existsSync(modules)) symlinkSync(sourceModules, modules, 'dir')
    makePlaceholders(appDir)
    const r = spawnSync(
      'npx',
      ['--no-install', 'playwright', 'test', '--list', '--reporter=json', ...specs],
      { cwd: appDir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...PLAYWRIGHT_ENV } },
    )
    if (r.error) throw r.error
    let report
    try { report = JSON.parse(r.stdout) } catch {
      throw new Error(`playwright test --list failed (exit ${r.status ?? r.signal}) for ${specs.join(', ')}:\n${(r.stderr || r.stdout || '').slice(-3000)}`)
    }
    const messages = (report.errors ?? []).map(e => String(e.message ?? e.value ?? JSON.stringify(e)))
    const noTests = messages.length > 0 && messages.every(m => /^Error: No tests found\./.test(m))
    if (r.status !== 0 && !noTests) {
      throw new Error(`playwright test --list failed (exit ${r.status ?? r.signal}) for ${specs.join(', ')}:\n${messages.join('\n') || (r.stderr || '').slice(-3000)}`)
    }
    if (noTests || !(report.suites ?? []).length) {
      console.log(`::warning::Playwright listed no tests for changed spec(s) ${specs.join(', ')} at ${sha.slice(0, 12)} (no configured project matches them, or a visual/phone project is off on this platform). The inventory job remains the full proof.`)
      return []
    }
    const inv = toInventory(report)
    if (inv.errors.length) throw new Error(`playwright test --list reported errors for ${specs.join(', ')}:\n${inv.errors.join('\n')}`)
    return inv.tests.map(({ project, file, title, status }) => ({ project, file, title, status }))
  } finally {
    if (added) {
      const removed = spawnSync('git', ['worktree', 'remove', '--force', tmp], { cwd: root, encoding: 'utf8' })
      if (removed.status !== 0) rmSync(tmp, { recursive: true, force: true })
    } else {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
}

function changedPaths(root, base, head) {
  const raw = git(root, ['diff', '--name-only', '--diff-filter=ACDMRT', '--no-renames', '-z', `${base}...${head}`])
  return raw.split('\0').filter(Boolean)
}

function addedDeclarations(root, base, head) {
  // As ci.yml's "Declared removals" step reads them: a file that's new at its path is added lines from first to last.
  const diff = git(root, ['diff', '--no-color', '--no-renames', '--unified=0', `${base}...${head}`, '--', ...REMOVALS_PATHS])
  const lines = diff.split('\n').filter(l => l.startsWith('+') && !l.startsWith('+++')).map(l => l.slice(1))
  return parseDeclarations(lines.join('\n'))
}

function countIds(tests) {
  const counts = new Map()
  for (const t of tests) {
    const key = `${t.project}\0${t.file}\0${t.title}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/**
 * Compare test titles in changed test files between base and head. Returns the undeclared removals, each with the
 * exact line to add under app/test-removals/. `log` receives the failure text.
 */
export function changedRemovals({ root, base, head, log = console.error }) {
  const baseTip = git(root, ['rev-parse', '--verify', `${base}^{commit}`]).trim()
  const headSha = git(root, ['rev-parse', '--verify', `${head}^{commit}`]).trim()
  // Titles are read where the head branched off, the same point base...head picks the changed files from. On a PR the
  // base is the target's tip, so a test the target gained after the branch point would otherwise read as removed.
  const mergeBase = spawnSync('git', ['merge-base', baseTip, headSha], { cwd: root, encoding: 'utf8' })
  const baseSha = mergeBase.status === 0 ? mergeBase.stdout.trim() : ''
  if (!FULL_SHA.test(baseSha)) throw new Error(`${base} and ${head} share no merge base, so the test removal check has nothing to compare against`)
  const changed = changedPaths(root, baseSha, headSha)
    .map(repoPath => ({ repoPath, info: testFileInfo(repoPath) }))
    .filter(x => x.info)
  if (!changed.length) return { removed: [], checkedFiles: 0 }

  const baseTests = []
  const headTests = []
  const playwrightBaseSpecs = []
  const playwrightHeadSpecs = []
  for (const { repoPath, info } of changed) {
    const atBase = fileExistsAt(root, baseSha, repoPath)
    const atHead = fileExistsAt(root, headSha, repoPath)
    if (info.kind === 'playwright') {
      const appSpec = repoPath.slice(4)
      if (atBase) playwrightBaseSpecs.push(appSpec)
      if (atHead) playwrightHeadSpecs.push(appSpec)
    } else {
      if (atBase) baseTests.push(...vitestEntries(root, baseSha, info, repoPath))
      if (atHead) headTests.push(...vitestEntries(root, headSha, info, repoPath))
    }
  }
  // A local push from a checkout without app/node_modules (a fresh worktree) can't list Playwright specs. Only the
  // hook may skip them, with a warning: CI installs the packages and runs this same check at minute 2, so nothing is
  // lost, and the rules forbid skipping the hook, so refusing here would block the push. In CI a missing install fails.
  const hasModules = existsSync(path.join(root, 'app', 'node_modules'))
  if (!hasModules && (playwrightBaseSpecs.length || playwrightHeadSpecs.length)) {
    if (process.env.CI) throw new Error('app/node_modules is missing; run npm install in app/ (or npm ci in CI) so Playwright can list changed specs')
    log(`Test removal check: skipped ${new Set([...playwrightBaseSpecs, ...playwrightHeadSpecs]).size} changed Playwright spec(s): app/node_modules is missing here (npm install in app/ to check them before push); CI checks them at minute 2.`)
    playwrightBaseSpecs.length = 0
    playwrightHeadSpecs.length = 0
  }
  // The base's specs are listed with the head's packages, so a head that drops a package a base spec imports can't
  // list them. That's a warning, not a failure: the inventory job lists the base with its own packages and is the proof.
  // A head that can't list its own specs fails, since its run would fail the same way.
  let listedBase = []
  try {
    listedBase = listPlaywright(root, baseSha, playwrightBaseSpecs)
  } catch (e) {
    log(`::warning::Test removal check: skipped the base side of ${playwrightBaseSpecs.join(', ')}: listing them at ${baseSha.slice(0, 12)} with this checkout's packages failed, so removals from them are left to the inventory job.\n${e.message}`)
  }
  const listedHead = listPlaywright(root, headSha, playwrightHeadSpecs)
  const changedPlaywright = new Set(changed.filter(x => x.info.kind === 'playwright').map(x => x.repoPath))
  const keepPlaywright = t => changedPlaywright.has(`app/e2e/${t.file}`)
  baseTests.push(...listedBase.filter(keepPlaywright))
  headTests.push(...listedHead.filter(keepPlaywright))

  const declarations = addedDeclarations(root, baseSha, headSha)
  const baseCounts = countIds(baseTests)
  const headCounts = countIds(headTests)
  const headHas = (project, file) => headTests.some(t => t.project === project && t.file === file)
  const removed = []
  const seen = new Set()
  for (const t of baseTests) {
    const key = `${t.project}\0${t.file}\0${t.title}`
    if (seen.has(key)) continue
    if ((headCounts.get(key) ?? 0) >= (baseCounts.get(key) ?? 0)) continue
    seen.add(key)
    // Tests a shared function registers (a contract run per target) get their group's title only at run time: the line
    // names the real id, which ends with the title read here.
    if (declarations.some(d => d.matches(t) || (d.project === t.project && d.file === t.file && d.text.endsWith(` > ${t.title}`)))) continue
    const fileLine = !headHas(t.project, t.file)
    const line = `${t.project}|${t.file}${fileLine ? '' : `|${t.title}`} -- ${DECLARATION_REASON}`
    removed.push({ key, test: t, line })
  }
  if (removed.length) {
    log(`Test removal check: ${removed.length} test(s) removed from changed test files with no line added under app/test-removals/:`)
    for (const r of removed) log(r.line)
    log('Add each line to a file of this change\'s own in app/test-removals/, named after its branch (replace the angle-bracket text with why it goes and what covers it now), or bring the test back. The inventory job remains the full proof.')
  }
  return { removed, checkedFiles: changed.length }
}

// --- pre-push hook checks -------------------------------------------------------------------------------------------

function runNode(root, script, args, env = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024 })
  if (r.error) throw r.error
  if (r.stdout) process.stdout.write(r.stdout)
  if (r.stderr) process.stderr.write(r.stderr)
  return r.status ?? 1
}

/** Commits in base..head (not on origin/main) whose message lacks a parseable Verified: trailer. */
export function missingTrailers(root, base, head) {
  const mainRef = git(root, ['rev-parse', '--verify', 'refs/remotes/origin/main']).trim()
  const args = ['log', '--no-merges', '--format=%H', `${base}..${head}`, '--not', mainRef]
  const commits = git(root, args).split('\n').filter(Boolean)
  const missing = []
  for (const c of commits) {
    const body = git(root, ['log', '-1', '--format=%B', c])
    const r = spawnSync('git', ['interpret-trailers', '--parse'], { cwd: root, encoding: 'utf8', input: body })
    if (r.status !== 0) throw new Error(`git interpret-trailers failed for ${c}: ${r.stderr}`)
    if (!/^Verified:[ \t]*\S/mi.test(r.stdout)) {
      const subject = git(root, ['log', '-1', '--format=%h %s', c]).trim()
      missing.push(subject)
    }
  }
  return missing
}

function prePushBase(root, localRef, oldSha, newSha) {
  if (oldSha && oldSha !== ZERO_SHA) {
    if (commitExists(root, oldSha)) return { base: oldSha }
    console.log(`::warning::The remote's old commit ${oldSha.slice(0, 12)} for ${localRef} is not in this checkout; comparing against the merge base with its upstream or origin/main instead.`)
  }
  const candidates = []
  if (localRef.startsWith('refs/heads/')) {
    const r = spawnSync('git', ['for-each-ref', '--format=%(upstream)', localRef], { cwd: root, encoding: 'utf8' })
    const upstream = r.status === 0 ? r.stdout.trim() : ''
    if (upstream) {
      const ref = upstream.startsWith('refs/') ? upstream : `refs/remotes/${upstream}`
      const upstreamSha = spawnSync('git', ['rev-parse', '--verify', '-q', `${ref}^{commit}`], { cwd: root, encoding: 'utf8' })
      if (upstreamSha.status === 0) candidates.push(ref)
    }
  }
  candidates.push('refs/remotes/origin/main')
  for (const ref of candidates) {
    const r = spawnSync('git', ['merge-base', newSha, ref], { cwd: root, encoding: 'utf8' })
    const mb = r.status === 0 ? r.stdout.trim() : ''
    if (FULL_SHA.test(mb)) return { base: mb }
  }
  throw new Error(`couldn't find a base commit for ${localRef} (${newSha.slice(0, 12)}): no remote old sha, upstream, or origin/main merge base. Run git fetch origin.`)
}

function mergeBase(root, a, b) {
  const r = spawnSync('git', ['merge-base', a, b], { cwd: root, encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : ''
}

function isAncestor(root, ancestor, descendant) {
  return spawnSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd: root, encoding: 'utf8' }).status === 0
}

/**
 * The base the test-removal check compares against. A branch that shares history with a remote fleet branch is
 * checked against its nearest merge base with one (the fleet branch a PR targets); otherwise against origin/main's.
 * The chosen merge base is never older than origin/main's, so a PR into main is checked at least as strictly as main.
 */
function removalBase(root, head) {
  const mainBase = mergeBase(root, head, 'refs/remotes/origin/main')
  if (!FULL_SHA.test(mainBase)) throw new Error(`no merge base between ${head.slice(0, 12)} and origin/main`)
  const fleetRefs = git(root, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/fleet/']).split('\n').filter(Boolean)
  let best
  for (const ref of fleetRefs) {
    const base = mergeBase(root, head, ref)
    if (!FULL_SHA.test(base)) continue
    if (base !== mainBase && !isAncestor(root, mainBase, base)) continue
    const away = Number(git(root, ['rev-list', '--count', `${base}..${head}`]).trim())
    if (!best || away < best.away) best = { base, away }
  }
  return best ? best.base : mainBase
}

function checkRange(root, base, head, label, scripts) {
  const failed = []
  console.log(`push checks (${label}): ${base.slice(0, 12)}..${head.slice(0, 12)}`)

  const missing = missingTrailers(root, base, head)
  if (missing.length) {
    console.error(`Verified trailer: ${missing.length} commit(s) lack a parseable 'Verified: <checks>' trailer:`)
    for (const s of missing) console.error(`  ${s}`)
    failed.push('Verified trailer')
  } else {
    console.log('Verified trailer: every pushed commit has one')
  }

  // A warning only: the hook can't see a PR's large-pr label, and the rules forbid skipping the hook, so a refusal here
  // would block every allowed large PR. pr-gates enforces the size with the labels in CI.
  if (runNode(root, scripts.prSize, [], { BASE: base, HEAD: head, PR_LABELS: '[]' }) !== 0)
    console.warn('PR size: over the limit without the large-pr label; pr-gates will refuse it unless the PR carries that label')
  if (runNode(root, scripts.commentIds, [base, head]) !== 0) failed.push('comment ids')
  if (runNode(root, scripts.scratchFiles, [base, head]) !== 0) failed.push('scratch files')

  // Against the branch's target (a fleet branch it shares history with, else main), not the pushed range: a test this
  // branch added in an earlier push never reached the target, so renaming or moving it is no removal.
  const removals = changedRemovals({ root, base: removalBase(root, head), head, log: (...a) => console.error(...a) })
  if (removals.removed.length) failed.push('test removals')
  else console.log(`Test removal check: no undeclared removals in ${removals.checkedFiles} changed test file(s)`)
  return failed
}

export function runPrePush({ root = process.cwd(), stdin = '', log = console.log } = {}) {
  const scripts = {
    prSize: fileURLToPath(new URL('./size/pr-size.mjs', import.meta.url)),
    commentIds: fileURLToPath(new URL('./check-comment-ids.mjs', import.meta.url)),
    scratchFiles: fileURLToPath(new URL('./check-scratch-files.mjs', import.meta.url)),
  }
  const r = spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/remotes/origin/main'], { cwd: root, encoding: 'utf8' })
  if (r.status !== 0) throw new Error('origin/main is missing; run git fetch origin before pushing (the pr-gates checks compare against it)')
  const updates = stdin.split('\n').map(l => l.trim()).filter(Boolean).map(line => {
    const [localRef, localSha, remoteRef, remoteSha] = line.split(/\s+/)
    return { localRef, localSha, remoteRef, remoteSha }
  }).filter(u => u.remoteRef?.startsWith('refs/heads/') && u.localSha && u.localSha !== ZERO_SHA)
  if (!updates.length) {
    log('push checks: no branch updates to check')
    return 0
  }
  let failed = []
  for (const u of updates) {
    if (!commitExists(root, u.localSha)) throw new Error(`The pushed commit ${u.localSha} is not in this checkout`)
    const { base } = prePushBase(root, u.localRef, u.remoteSha, u.localSha)
    log('') // separate range blocks
    failed = [...failed, ...checkRange(root, base, u.localSha, `${u.localRef}`, scripts).map(f => `${u.localRef}: ${f}`)]
  }
  if (failed.length) {
    console.error(`\npush checks FAILED: ${failed.join(', ')}`)
    return 1
  }
  console.log('\npush checks passed')
  return 0
}

function main(argv) {
  if (argv[0] === '--removed') {
    const [base, head] = argv.slice(1)
    if (!base || !head || argv.length !== 3) {
      console.error('usage: node app/scripts/pre-push.mjs --removed <base> <head>')
      return 2
    }
    const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim()
    if (!root) throw new Error('not inside a git checkout')
    const r = changedRemovals({ root, base, head, log: (...a) => console.error(...a) })
    if (r.removed.length) return 1
    console.log(`Test removal check: no undeclared removals in ${r.checkedFiles} changed test file(s)`)
    return 0
  }
  if (argv.length) {
    console.error('usage: node app/scripts/pre-push.mjs [--removed <base> <head>]')
    return 2
  }
  const root = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim()
  if (!root) throw new Error('not inside a git checkout')
  const stdin = readFileSync(0, 'utf8')
  return runPrePush({ root, stdin })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (e) {
    console.error(`pre-push: ${e.message}`)
    process.exitCode = 1
  }
}
