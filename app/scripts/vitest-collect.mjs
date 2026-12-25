#!/usr/bin/env node
// Every test a Vitest workspace collects, loaded the way a run loads it (codebase health round, PR-7 round 1): each test
// file is imported in its project's pool and its test functions are registered, none is run. Unlike `vitest list`'s
// default static parse, this expands what only runs at load time: `.each`/`.for` tables, tests made in a loop, and
// `skipIf`/`runIf` (a test they skip is still listed, with its skip). Writes a test-inventory/1 file
// (scripts/test-inventory.mjs).
//
// Why not `vitest list --no-static-parse`: it drops its whole JSON when any unhandled error fires during collection,
// and still exits 0. A file that starts a lazy import while it loads (the demo agent's engine) and finishes collecting
// before that import does gets its environment torn down under it, which raises an EnvironmentTeardownError after the
// file's tests are registered. Here that one error is counted and printed; any other unhandled error, or a file that
// fails to load, fails the collect (exit 1).
//
// Vitest is loaded from <dir>'s own install (hub/ and runner/ install apart from app/), or from --vitest's.
// Usage: node scripts/vitest-collect.mjs <dir> <out file> [--root <dir>] [--suite <label>] [--project <name>]...
//          [--vitest <dir>]
//   --root: ids' file paths are relative to it (default <dir>); --suite: prefixes every project (`hub/node`).
import { realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { FORMAT, normalTitle } from './test-inventory.mjs'

/** An unhandled error that only means a lazy import outlived its file's collection. */
export const isTeardownOnly = e => e?.name === 'EnvironmentTeardownError'

/** The inventory entries of collected test modules: every test, skipped ones too, with its skip mode. */
export function entriesOf(testModules, { root, suite }) {
  const tests = [], failed = []
  const project = name => (suite ? `${suite}/${name || '(default)'}` : name || '(default)')
  for (const mod of testModules) {
    const file = path.relative(root, mod.moduleId).split(path.sep).join('/')
    if (file.startsWith('..') || path.isAbsolute(file)) throw new Error(`${mod.moduleId} is outside ${root}`)
    const errors = mod.errors()
    if (errors.length || mod.state() === 'failed') {
      failed.push(`${file}: ${String(errors[0]?.message ?? 'failed to load').split('\n')[0]}`)
      continue
    }
    for (const t of mod.children.allTests()) {
      const mode = t.options.mode
      tests.push({ project: project(t.project.name), file, title: normalTitle(t.fullName), status: 'listed', ...(mode === 'skip' || mode === 'todo' ? { skip: mode } : {}) })
    }
  }
  return { tests, failed }
}

export async function collect({ dir, root = dir, suite, projects = [], vitestFrom = dir }) {
  // Vitest reports real paths (macOS's /var is /private/var).
  dir = realpathSync(dir); root = realpathSync(root)
  const req = createRequire(path.join(vitestFrom, 'package.json'))
  const { createVitest } = await import(pathToFileURL(req.resolve('vitest/node')).href)
  const load = async (filters, extra) => {
    const vitest = await createVitest('test', { root: dir, watch: false, run: true, ...(projects.length ? { project: projects } : {}), ...extra })
    try {
      const { testModules, unhandledErrors } = await vitest.collect(filters, { staticParse: false })
      const other = unhandledErrors.filter(e => !isTeardownOnly(e))
      return { testModules, other, teardownOnly: unhandledErrors.length - other.length }
    } finally {
      await vitest.close()
    }
  }
  const stackOf = (e, lines) => String(e?.stack ?? e).split('\n').slice(0, lines)
  // Each file on its own graph, as a run loads it: here an unhandled error is the files' own, and fails the collect.
  const onOwnGraph = async filters => {
    const loaded = await load(filters, {})
    if (loaded.other.length) throw new Error(`${loaded.other.length} unhandled error(s) while collecting; the first: ${stackOf(loaded.other[0], 4).join('\n')}`)
    return loaded
  }
  // No test runs, so a file needs no module graph of its own: each worker imports a module once and every later file
  // reuses it, where importing the graph anew for each file was nearly all of a collect's time.
  // A file can list fewer tests that way without failing (an earlier file already ran the import that adds them). Which
  // file loses depends on the order, so the files load in both orders, and any difference means the shared graph can't
  // be trusted: every file then loads on its own, as a run does.
  const inOrder = sign => ({ isolate: false, sequence: { sequencer: class {
    shard(files) { return files }
    sort(files) { return [...files].sort((a, b) => sign * (a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : 0)) }
  } } })
  // Work one file starts as it loads can also outlive it and throw among other files' modules, at random. So any
  // unhandled error on a shared graph means the same: every file loads on its own.
  const forward = await load([], inOrder(1))
  const back = forward.other.length ? { testModules: [], other: [], teardownOnly: 0 } : await load([], inOrder(-1))
  const crashed = [...forward.other, ...back.other]
  const broken = m => m.errors().length > 0 || m.state() === 'failed'
  const key = m => JSON.stringify([m.project.name, m.moduleId])
  // A file that fails beside others in either order (it seeds the database as it loads, say) isn't compared: it loads
  // on its own below.
  const again = new Set([...forward.testModules, ...back.testModules].filter(broken).map(key))
  const listed = ({ testModules }) => new Map(testModules.filter(m => !again.has(key(m)))
    .map(m => [key(m), JSON.stringify([...m.children.allTests()].map(t => [normalTitle(t.fullName), t.options.mode]).sort())]))
  const other = listed(back)
  const differ = crashed.length ? [] : [...listed(forward)].filter(([k, ids]) => other.get(k) !== ids).map(([k]) => path.relative(root, JSON.parse(k)[1]))
  const distrust = crashed.length
    ? `an unhandled error while the files shared a module graph (${stackOf(crashed[0], 2).map(l => l.trim()).join(' ')})`
    : differ.length ? `${differ.length} test file(s) list other tests when the load order changes (${differ.slice(0, 5).join(', ')})` : ''
  let testModules, last
  if (distrust) {
    console.log(`::warning::Every test file is loaded on its own: ${distrust}`)
    last = await onOwnGraph([])
    testModules = last.testModules
  } else {
    last = again.size ? await onOwnGraph([...new Set([...again].map(k => JSON.parse(k)[1]))]) : { testModules: [], teardownOnly: 0 }
    const retried = last.testModules.filter(m => again.has(key(m)))
    if (retried.length !== again.size) throw new Error(`${again.size} test file(s) failed beside others, but ${retried.length} of them loaded again`)
    testModules = [...forward.testModules.filter(m => !again.has(key(m))), ...retried]
  }
  const { tests, failed } = entriesOf(testModules, { root, suite })
  if (failed.length) throw new Error(`${failed.length} test file(s) failed to load:\n${failed.slice(0, 20).join('\n')}`)
  return { inventory: { format: FORMAT, errors: [], tests }, files: testModules.length, alone: distrust ? testModules.length : again.size, teardownOnly: forward.teardownOnly + back.teardownOnly + last.teardownOnly }
}

function parseArgs(argv) {
  const [dir, out, ...rest] = argv
  if (!dir || !out) throw new Error('usage: vitest-collect.mjs <dir> <out file> [--root <dir>] [--suite <label>] [--project <name>]... [--vitest <dir>]')
  const opts = { dir: path.resolve(dir), out: path.resolve(out), projects: [] }
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]]
    if (!value) throw new Error(`${flag} needs a value`)
    if (flag === '--root') opts.root = path.resolve(value)
    else if (flag === '--suite') opts.suite = value
    else if (flag === '--project') opts.projects.push(value)
    else if (flag === '--vitest') opts.vitestFrom = path.resolve(value)
    else throw new Error(`unknown flag ${flag}`)
  }
  return opts
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const { inventory, files, alone, teardownOnly } = await collect(opts)
    if (!inventory.tests.length) throw new Error('the collect names no test')
    writeFileSync(opts.out, JSON.stringify(inventory) + '\n')
    console.log(`${path.basename(opts.out)}: ${inventory.tests.length} tests in ${files} files${alone ? `, ${alone} loaded again on their own` : ''}${teardownOnly ? ` (${teardownOnly} lazy import(s) outlived their file's collection; tests were already registered)` : ''}`)
    // Vitest's pools can keep the event loop alive after close.
    process.exit(0)
  } catch (e) {
    console.error(`vitest-collect: ${e.message}`)
    process.exit(1)
  }
}
