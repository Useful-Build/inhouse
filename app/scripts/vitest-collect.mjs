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
  const vitest = await createVitest('test', { root: dir, watch: false, run: true, ...(projects.length ? { project: projects } : {}) })
  try {
    const { testModules, unhandledErrors } = await vitest.collect([], { staticParse: false })
    const other = unhandledErrors.filter(e => !isTeardownOnly(e))
    if (other.length) throw new Error(`${other.length} unhandled error(s) while collecting; the first: ${String(other[0]?.stack ?? other[0]).split('\n').slice(0, 4).join('\n')}`)
    const { tests, failed } = entriesOf(testModules, { root, suite })
    if (failed.length) throw new Error(`${failed.length} test file(s) failed to load:\n${failed.slice(0, 20).join('\n')}`)
    return { inventory: { format: FORMAT, errors: [], tests }, files: testModules.length, teardownOnly: unhandledErrors.length - other.length }
  } finally {
    await vitest.close()
  }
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
    const { inventory, files, teardownOnly } = await collect(opts)
    if (!inventory.tests.length) throw new Error('the collect names no test')
    writeFileSync(opts.out, JSON.stringify(inventory) + '\n')
    console.log(`${path.basename(opts.out)}: ${inventory.tests.length} tests in ${files} files${teardownOnly ? ` (${teardownOnly} lazy import(s) outlived their file's collection; tests were already registered)` : ''}`)
    // Vitest's pools can keep the event loop alive after close.
    process.exit(0)
  } catch (e) {
    console.error(`vitest-collect: ${e.message}`)
    process.exit(1)
  }
}
